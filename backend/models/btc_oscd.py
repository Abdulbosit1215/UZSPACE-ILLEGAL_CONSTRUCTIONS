"""BTC-B (Be The Change) Sentinel-2 OSCD pretrained change detection model.

Upstream project:
  Rolih, B., Fucka, M., Wolf, F., & Cehovin Zajc, L. (2025),
  "Be the Change You Want to See: Revisiting Remote Sensing Change Detection Practices",
  IEEE Transactions on Geoscience and Remote Sensing (TGRS 2025).
  https://github.com/blaz-r/BTC-change-detection (MIT License)

Pretrained checkpoint:
  https://huggingface.co/blaz-r/BTC-B_oscd96 (trained directly on Copernicus Sentinel-2 OSCD).

Architecture:
  Siamese Swin-Base encoder (stages 1-4) -> SubDiff (f1 - f2) -> UperNetHead -> 1-channel change logit.
"""

from __future__ import annotations

from pathlib import Path
from typing import Sequence

import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors.torch import load_file
from transformers import AutoConfig, SwinBackbone


class UperNetConvModule(nn.Module):
    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_size: int | tuple[int, int],
        padding: int | tuple[int, int] = 0,
        bias: bool = False,
        dilation: int | tuple[int, int] = 1,
    ) -> None:
        super().__init__()
        self.conv = nn.Conv2d(
            in_channels=in_channels,
            out_channels=out_channels,
            kernel_size=kernel_size,
            padding=padding,
            bias=bias,
            dilation=dilation,
        )
        self.batch_norm = nn.BatchNorm2d(out_channels)
        self.activation = nn.ReLU()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.activation(self.batch_norm(self.conv(x)))


class UperNetPyramidPoolingBlock(nn.Module):
    def __init__(self, pool_scale: int, in_channels: int, channels: int) -> None:
        super().__init__()
        self.layers = [
            nn.AdaptiveAvgPool2d(pool_scale),
            UperNetConvModule(in_channels, channels, kernel_size=1),
        ]
        for i, layer in enumerate(self.layers):
            self.add_module(str(i), layer)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = x
        for layer in self.layers:
            out = layer(out)
        return out


class UperNetPyramidPoolingModule(nn.Module):
    def __init__(
        self,
        pool_scales: tuple[int, ...],
        in_channels: int,
        channels: int,
        align_corners: bool = False,
    ) -> None:
        super().__init__()
        self.align_corners = align_corners
        self.blocks: list[UperNetPyramidPoolingBlock] = []
        for i, scale in enumerate(pool_scales):
            block = UperNetPyramidPoolingBlock(scale, in_channels, channels)
            self.blocks.append(block)
            self.add_module(str(i), block)

    def forward(self, x: torch.Tensor) -> list[torch.Tensor]:
        return [
            F.interpolate(ppm(x), size=x.shape[2:], mode="bilinear", align_corners=self.align_corners)
            for ppm in self.blocks
        ]


class BTCUperNetHead(nn.Module):
    """Exact UperNet decoder matching blaz-r/BTC-B_oscd96 state_dict keys."""

    def __init__(
        self,
        input_sizes: Sequence[int] = (128, 256, 512, 1024),
        out_channels: int = 1,
        hidden_size: int = 512,
        out_size: tuple[int, int] = (256, 256),
    ) -> None:
        super().__init__()
        self.pool_scales = (1, 2, 3, 6)
        self.in_channels = [int(c) for c in input_sizes]
        self.channels = hidden_size
        self.align_corners = False
        self.out_size = out_size

        self.classifier = nn.Conv2d(self.channels, out_channels, kernel_size=1)
        self.psp_modules = UperNetPyramidPoolingModule(
            self.pool_scales, self.in_channels[-1], self.channels, align_corners=self.align_corners
        )
        self.bottleneck = UperNetConvModule(
            self.in_channels[-1] + len(self.pool_scales) * self.channels,
            self.channels,
            kernel_size=3,
            padding=1,
        )
        self.lateral_convs = nn.ModuleList(
            [UperNetConvModule(c, self.channels, kernel_size=1) for c in self.in_channels[:-1]]
        )
        self.fpn_convs = nn.ModuleList(
            [UperNetConvModule(self.channels, self.channels, kernel_size=3, padding=1) for _ in self.in_channels[:-1]]
        )
        self.fpn_bottleneck = UperNetConvModule(
            len(self.in_channels) * self.channels, self.channels, kernel_size=3, padding=1
        )

    def forward(self, features: list[torch.Tensor], out_size: tuple[int, int] | None = None) -> torch.Tensor:
        laterals = [conv(features[i]) for i, conv in enumerate(self.lateral_convs)]
        psp_outs = [features[-1], *self.psp_modules(features[-1])]
        laterals.append(self.bottleneck(torch.cat(psp_outs, dim=1)))

        n_levels = len(laterals)
        for i in range(n_levels - 1, 0, -1):
            laterals[i - 1] = laterals[i - 1] + F.interpolate(
                laterals[i], size=laterals[i - 1].shape[2:], mode="bilinear", align_corners=self.align_corners
            )

        fpn_outs = [self.fpn_convs[i](laterals[i]) for i in range(n_levels - 1)]
        fpn_outs.append(laterals[-1])
        for i in range(n_levels - 1, 0, -1):
            fpn_outs[i] = F.interpolate(
                fpn_outs[i], size=fpn_outs[0].shape[2:], mode="bilinear", align_corners=self.align_corners
            )

        fused = self.fpn_bottleneck(torch.cat(fpn_outs, dim=1))
        logits = self.classifier(fused)
        target = out_size or self.out_size
        return F.interpolate(logits, size=target, mode="bilinear", align_corners=self.align_corners)


class _EncoderWrapper(nn.Module):
    def __init__(self, backbone: SwinBackbone) -> None:
        super().__init__()
        self.backbone = backbone

    def forward(self, x: torch.Tensor) -> list[torch.Tensor]:
        return list(self.backbone(x).feature_maps)


class BTCChangeDetector(nn.Module):
    """Self-contained inference module matching blaz-r/BTC-B_oscd96 checkpoint."""

    IMAGENET_MEAN = (0.485, 0.456, 0.406)
    IMAGENET_STD = (0.229, 0.224, 0.225)

    def __init__(self, swin_config, out_size: tuple[int, int] = (256, 256)) -> None:
        super().__init__()
        backbone = SwinBackbone(swin_config)
        self.enc = _EncoderWrapper(backbone)
        self.dec = BTCUperNetHead(
            input_sizes=tuple(backbone.channels),
            out_channels=1,
            hidden_size=512,
            out_size=out_size,
        )

    def forward(self, img_a: torch.Tensor, img_b: torch.Tensor) -> torch.Tensor:
        """Return change logits of shape (B, 1, H, W) for ImageNet-normalized inputs."""
        h, w = img_a.shape[-2:]
        feats = self.enc(torch.cat([img_a, img_b], dim=0))
        diffs = []
        for f in feats:
            f1, f2 = f.chunk(2, dim=0)
            diffs.append(f1 - f2)
        return self.dec(diffs, out_size=(h, w))

    def predict_proba(self, img_a: torch.Tensor, img_b: torch.Tensor) -> torch.Tensor:
        """Return change probability in [0, 1] of shape (B, H, W)."""
        return torch.sigmoid(self.forward(img_a, img_b)).squeeze(1)


def _remap_swin_v4_to_v5(state: dict[str, torch.Tensor], target_keys: set[str]) -> dict[str, torch.Tensor]:
    """Map transformers v4 SwinBackbone keys in BTC-B_oscd96 checkpoint to v5 SwinBackbone keys if needed."""
    needs_v5 = any(k.startswith("enc.backbone.swin.") for k in target_keys)
    if not needs_v5:
        return state

    remapped: dict[str, torch.Tensor] = {}
    for k, v in state.items():
        if k.endswith(".attention.self.relative_position_index"):
            continue
        nk = k
        if nk.startswith("enc.backbone.embeddings."):
            nk = "enc.backbone.swin." + nk[len("enc.backbone."):]
        elif nk.startswith("enc.backbone.encoder."):
            nk = "enc.backbone.swin." + nk[len("enc.backbone."):]
        nk = nk.replace(".attention.self.query.", ".attention.q_proj.")
        nk = nk.replace(".attention.self.key.", ".attention.k_proj.")
        nk = nk.replace(".attention.self.value.", ".attention.v_proj.")
        nk = nk.replace(".attention.output.dense.", ".attention.o_proj.")
        nk = nk.replace(
            ".attention.self.relative_position_bias_table",
            ".attention.relative_position_bias.relative_position_bias_table",
        )
        nk = nk.replace(".intermediate.dense.", ".mlp.fc1.")
        if ".attention." not in nk:
            nk = nk.replace(".output.dense.", ".mlp.fc2.")
        remapped[nk] = v
    return remapped


def load_btc_oscd(
    weights_path: Path,
    backbone_config_path: Path | None = None,
    device: str = "cpu",
) -> BTCChangeDetector:
    """Load blaz-r/BTC-B_oscd96 safetensors with strict=True (no Mask2Former weight download)."""
    if backbone_config_path and backbone_config_path.exists():
        m2f_cfg = AutoConfig.from_pretrained(str(backbone_config_path.parent))
    else:
        m2f_cfg = AutoConfig.from_pretrained("facebook/mask2former-swin-base-IN21k-cityscapes-semantic")

    swin_cfg = m2f_cfg.backbone_config
    swin_cfg.out_features = ["stage1", "stage2", "stage3", "stage4"]
    model = BTCChangeDetector(swin_cfg, out_size=(256, 256))
    state = load_file(str(weights_path))
    state = _remap_swin_v4_to_v5(state, set(model.state_dict().keys()))
    missing, unexpected = model.load_state_dict(state, strict=False)
    # In transformers v5, SwinBackbone wraps SwinModel whose final layernorm is unused when extracting stage feature maps
    allowed_missing = {"enc.backbone.swin.layernorm.weight", "enc.backbone.swin.layernorm.bias"}
    extra_missing = set(missing) - allowed_missing
    if extra_missing or unexpected:
        raise RuntimeError(f"BTC-B_oscd96 state_dict mismatch: missing={sorted(extra_missing)}, unexpected={unexpected}")
    model.eval().to(device)
    for p in model.parameters():
        p.requires_grad = False
    return model
