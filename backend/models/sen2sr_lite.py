"""ESA OpenSR SEN2SRLite (NonReference_RGBN_x4) 4x Sentinel-2 Super-Resolution.

Upstream project:
  ESAOpenSR/SEN2SR (CC0-1.0 License)
  https://github.com/ESAOpenSR/SEN2SR
  Checkpoint: https://huggingface.co/tacofoundation/SEN2SR (SEN2SRLite/NonReference_RGBN_x4)

Enhances 10 m Sentinel-2 RGB+NIR [B04, B03, B02, B08] surface reflectance to 2.5 m
using a Swift Parameter-free Attention Network (SPAN) with a Fourier low-pass
HardConstraint ensuring radiometric consistency with the original 10 m observations.
"""

from __future__ import annotations

from collections import OrderedDict
from pathlib import Path
from typing import Optional

import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors.torch import load_file


def _make_pair(value: int | tuple[int, int]) -> tuple[int, int]:
    return (value, value) if isinstance(value, int) else value


def _conv_layer(in_channels: int, out_channels: int, kernel_size: int, bias: bool = True) -> nn.Conv2d:
    ks = _make_pair(kernel_size)
    padding = ((ks[0] - 1) // 2, (ks[1] - 1) // 2)
    return nn.Conv2d(in_channels, out_channels, ks, padding=padding, bias=bias)


def _sequential(*args: nn.Module) -> nn.Sequential:
    if len(args) == 1 and isinstance(args[0], OrderedDict):
        raise NotImplementedError("sequential does not support OrderedDict input.")
    modules: list[nn.Module] = []
    for m in args:
        if isinstance(m, nn.Sequential):
            modules.extend(m.children())
        else:
            modules.append(m)
    return nn.Sequential(*modules)


def _pixelshuffle_block(in_channels: int, out_channels: int, upscale_factor: int = 4, kernel_size: int = 3) -> nn.Sequential:
    conv = _conv_layer(in_channels, out_channels * (upscale_factor**2), kernel_size)
    return _sequential(conv, nn.PixelShuffle(upscale_factor))


class Conv3XC(nn.Module):
    """3-stage re-parameterizable convolution block used in SPAN / SEN2SRLite."""

    def __init__(
        self,
        c_in: int,
        c_out: int,
        gain1: int = 1,
        s: int = 1,
        bias: bool = True,
        relu: bool = False,
        train_mode: bool = False,
    ) -> None:
        super().__init__()
        self.train_mode = train_mode
        self.stride = s
        self.has_relu = relu
        self._params_synced = False
        gain = gain1

        self.sk = nn.Conv2d(c_in, c_out, kernel_size=1, padding=0, stride=s, bias=bias)
        self.conv = nn.Sequential(
            nn.Conv2d(c_in, c_in * gain, kernel_size=1, padding=0, bias=bias),
            nn.Conv2d(c_in * gain, c_out * gain, kernel_size=3, stride=s, padding=0, bias=bias),
            nn.Conv2d(c_out * gain, c_out, kernel_size=1, padding=0, bias=bias),
        )
        self.eval_conv = nn.Conv2d(c_in, c_out, kernel_size=3, padding=1, stride=s, bias=bias)
        self.eval_conv.weight.requires_grad = False
        if self.eval_conv.bias is not None:
            self.eval_conv.bias.requires_grad = False
        self.update_params()

    def update_params(self) -> None:
        w1 = self.conv[0].weight.data.clone().detach()
        b1 = self.conv[0].bias.detach().clone() if self.conv[0].bias is not None else w1.new_zeros(w1.shape[0])
        w2 = self.conv[1].weight.data.clone().detach()
        b2 = self.conv[1].bias.detach().clone() if self.conv[1].bias is not None else w2.new_zeros(w2.shape[0])
        w3 = self.conv[2].weight.data.clone().detach()
        b3 = self.conv[2].bias.detach().clone() if self.conv[2].bias is not None else w3.new_zeros(w3.shape[0])

        w = (
            F.conv2d(w1.flip(2, 3).permute(1, 0, 2, 3), w2, padding=2, stride=1)
            .flip(2, 3)
            .permute(1, 0, 2, 3)
        )
        b = (w2 * b1.reshape(1, -1, 1, 1)).sum((1, 2, 3)) + b2
        weight_concat = (
            F.conv2d(w.flip(2, 3).permute(1, 0, 2, 3), w3, padding=0, stride=1)
            .flip(2, 3)
            .permute(1, 0, 2, 3)
        )
        bias_concat = (w3 * b.reshape(1, -1, 1, 1)).sum((1, 2, 3)) + b3

        sk_w = F.pad(self.sk.weight.data.clone().detach(), [1, 1, 1, 1])
        sk_b = self.sk.bias.detach().clone() if self.sk.bias is not None else sk_w.new_zeros(sk_w.shape[0])

        self.eval_conv.weight.data = weight_concat + sk_w
        if self.eval_conv.bias is not None:
            self.eval_conv.bias.data = bias_concat + sk_b
        self._params_synced = True

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.train_mode:
            out = self.conv(F.pad(x, (1, 1, 1, 1), "constant", 0)) + self.sk(x)
        else:
            if not self._params_synced:
                self.update_params()
            out = self.eval_conv(x)
        if self.has_relu:
            out = F.leaky_relu(out, negative_slope=0.05)
        return out


class SPAB(nn.Module):
    """Self-parameterized attention block from ESAOpenSR/SEN2SR."""

    def __init__(
        self,
        in_channels: int,
        mid_channels: Optional[int] = None,
        out_channels: Optional[int] = None,
        train_mode: bool = False,
        bias: bool = True,
    ) -> None:
        super().__init__()
        mid_channels = mid_channels or in_channels
        out_channels = out_channels or in_channels
        self.c1_r = Conv3XC(in_channels, mid_channels, gain1=2, s=1, train_mode=train_mode)
        self.c2_r = Conv3XC(mid_channels, mid_channels, gain1=2, s=1, train_mode=train_mode)
        self.c3_r = Conv3XC(mid_channels, out_channels, gain1=2, s=1, train_mode=train_mode)
        self.act1 = nn.SiLU(inplace=True)
        self.act2 = nn.LeakyReLU(0.1, inplace=True)

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        out1 = self.c1_r(x)
        out2 = self.c2_r(self.act1(out1))
        out3 = self.c3_r(self.act1(out2))
        sim_att = torch.sigmoid(out3) - 0.5
        out = (out3 + x) * sim_att
        return out, out1, sim_att


class CNNSR(nn.Module):
    """SPAN architecture matching ESAOpenSR SEN2SRLite/NonReference_RGBN_x4."""

    def __init__(
        self,
        in_channels: int = 4,
        out_channels: int = 4,
        feature_channels: int = 24,
        upscale: int = 4,
        bias: bool = True,
        train_mode: bool = False,
        num_blocks: int = 6,
    ) -> None:
        super().__init__()
        self.conv_1 = Conv3XC(in_channels, feature_channels, gain1=2, s=1, train_mode=train_mode)
        self.blocks = nn.ModuleList(
            [SPAB(feature_channels, bias=bias, train_mode=train_mode) for _ in range(num_blocks)]
        )
        self.conv_cat = _conv_layer(feature_channels * 4, feature_channels, kernel_size=1, bias=True)
        self.conv_2 = Conv3XC(feature_channels, feature_channels, gain1=2, s=1, train_mode=train_mode)
        self.upsampler = _pixelshuffle_block(feature_channels, out_channels, upscale_factor=upscale)

    def sync_eval_convs(self) -> None:
        for m in self.modules():
            if isinstance(m, Conv3XC):
                m.update_params()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out_feature = self.conv_1(x)
        # Exact compatibility behavior required for published SEN2SRLite weights
        out_b1 = out_feature
        out_blast = out_feature
        out = out_feature
        for index, block in enumerate(self.blocks):
            out, out2, _ = block(out_feature)
            if index == 0:
                out_b1 = out
            if index == len(self.blocks) - 1:
                out_blast = out2
        out_bn = self.conv_2(out)
        fused = self.conv_cat(torch.cat([out_feature, out_bn, out_b1, out_blast], dim=1))
        return self.upsampler(fused)


class HardConstraint(nn.Module):
    """Fourier low-pass radiometric consistency module for SEN2SRLite (512x512 output)."""

    def __init__(self, low_pass_mask: torch.Tensor) -> None:
        super().__init__()
        self.register_buffer("low_pass_mask", low_pass_mask.float())

    def forward(self, lr: torch.Tensor, sr: torch.Tensor) -> torch.Tensor:
        lr_up = F.interpolate(lr.float(), size=sr.shape[-2:], mode="bicubic", antialias=True)
        sr_f = sr.float()
        sr_fft = torch.fft.fftshift(torch.fft.fftn(sr_f, dim=(-2, -1)))
        lr_fft = torch.fft.fftshift(torch.fft.fftn(lr_up, dim=(-2, -1)))
        mask = self.low_pass_mask
        if mask.shape[-2:] != sr.shape[-2:]:
            mask = F.interpolate(
                mask.view(1, 1, *mask.shape[-2:]),
                size=sr.shape[-2:],
                mode="bilinear",
                align_corners=False,
            )[0, 0]
        hybrid_fft = lr_fft * mask + sr_fft * (1.0 - mask)
        return torch.real(torch.fft.ifft2(torch.fft.ifftshift(hybrid_fft))).clamp(0.0, 1.5)


class SEN2SRLiteModel(nn.Module):
    """Composite SEN2SRLite (CNNSR + HardConstraint) producing 4x 2.5m RGB+NIR output."""

    def __init__(self, sr_model: CNNSR, hard_constraint: HardConstraint) -> None:
        super().__init__()
        self.sr_model = sr_model
        self.hard_constraint = hard_constraint

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        sr = torch.clamp(self.sr_model(x), min=0.0)
        return self.hard_constraint(x, sr)


def load_sen2sr_lite(model_path: Path, hard_constraint_path: Path, device: str = "cpu") -> SEN2SRLiteModel:
    """Load official ESAOpenSR SEN2SRLite weights with strict=True."""
    sr = CNNSR(
        in_channels=4,
        out_channels=4,
        feature_channels=24,
        upscale=4,
        bias=True,
        train_mode=False,
        num_blocks=6,
    )
    sr.load_state_dict(load_file(str(model_path)), strict=True)
    sr.sync_eval_convs()
    hc_weights = load_file(str(hard_constraint_path))["weights"]
    hc = HardConstraint(hc_weights)
    model = SEN2SRLiteModel(sr, hc).eval().to(device)
    for p in model.parameters():
        p.requires_grad = False
    return model
