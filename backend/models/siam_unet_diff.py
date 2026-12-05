"""Canonical SiamUnet_diff bi-temporal RGB change detection model.

Architecture reference:
  Daudt, R. C., Le Saux, B., & Boulch, A. (2018),
  "Fully Convolutional Siamese Networks for Change Detection", IEEE ICIP 2018.
  https://github.com/rcdaudt/fully_convolutional_change_detection

Pretrained checkpoint:
  HZDR-FWGEL/UCD-LEVIRCD256-SiamUDiff (model.safetensors, trained on LEVIR-CD 256x256).
"""

from __future__ import annotations

from pathlib import Path
import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors.torch import load_file


class SiamUnetDiff(nn.Module):
    """Siamese U-Net Difference segmentation network (16-32-64-128 channels)."""

    def __init__(self, input_nbr: int = 3, label_nbr: int = 2) -> None:
        super().__init__()
        self.input_nbr = input_nbr

        self.conv11 = nn.Conv2d(input_nbr, 16, kernel_size=3, padding=1)
        self.bn11 = nn.BatchNorm2d(16)
        self.do11 = nn.Dropout2d(p=0.2)
        self.conv12 = nn.Conv2d(16, 16, kernel_size=3, padding=1)
        self.bn12 = nn.BatchNorm2d(16)
        self.do12 = nn.Dropout2d(p=0.2)

        self.conv21 = nn.Conv2d(16, 32, kernel_size=3, padding=1)
        self.bn21 = nn.BatchNorm2d(32)
        self.do21 = nn.Dropout2d(p=0.2)
        self.conv22 = nn.Conv2d(32, 32, kernel_size=3, padding=1)
        self.bn22 = nn.BatchNorm2d(32)
        self.do22 = nn.Dropout2d(p=0.2)

        self.conv31 = nn.Conv2d(32, 64, kernel_size=3, padding=1)
        self.bn31 = nn.BatchNorm2d(64)
        self.do31 = nn.Dropout2d(p=0.2)
        self.conv32 = nn.Conv2d(64, 64, kernel_size=3, padding=1)
        self.bn32 = nn.BatchNorm2d(64)
        self.do32 = nn.Dropout2d(p=0.2)
        self.conv33 = nn.Conv2d(64, 64, kernel_size=3, padding=1)
        self.bn33 = nn.BatchNorm2d(64)
        self.do33 = nn.Dropout2d(p=0.2)

        self.conv41 = nn.Conv2d(64, 128, kernel_size=3, padding=1)
        self.bn41 = nn.BatchNorm2d(128)
        self.do41 = nn.Dropout2d(p=0.2)
        self.conv42 = nn.Conv2d(128, 128, kernel_size=3, padding=1)
        self.bn42 = nn.BatchNorm2d(128)
        self.do42 = nn.Dropout2d(p=0.2)
        self.conv43 = nn.Conv2d(128, 128, kernel_size=3, padding=1)
        self.bn43 = nn.BatchNorm2d(128)
        self.do43 = nn.Dropout2d(p=0.2)

        self.upconv4 = nn.ConvTranspose2d(128, 128, kernel_size=3, padding=1, stride=2, output_padding=1)
        self.conv43d = nn.ConvTranspose2d(256, 128, kernel_size=3, padding=1)
        self.bn43d = nn.BatchNorm2d(128)
        self.do43d = nn.Dropout2d(p=0.2)
        self.conv42d = nn.ConvTranspose2d(128, 128, kernel_size=3, padding=1)
        self.bn42d = nn.BatchNorm2d(128)
        self.do42d = nn.Dropout2d(p=0.2)
        self.conv41d = nn.ConvTranspose2d(128, 64, kernel_size=3, padding=1)
        self.bn41d = nn.BatchNorm2d(64)
        self.do41d = nn.Dropout2d(p=0.2)

        self.upconv3 = nn.ConvTranspose2d(64, 64, kernel_size=3, padding=1, stride=2, output_padding=1)
        self.conv33d = nn.ConvTranspose2d(128, 64, kernel_size=3, padding=1)
        self.bn33d = nn.BatchNorm2d(64)
        self.do33d = nn.Dropout2d(p=0.2)
        self.conv32d = nn.ConvTranspose2d(64, 64, kernel_size=3, padding=1)
        self.bn32d = nn.BatchNorm2d(64)
        self.do32d = nn.Dropout2d(p=0.2)
        self.conv31d = nn.ConvTranspose2d(64, 32, kernel_size=3, padding=1)
        self.bn31d = nn.BatchNorm2d(32)
        self.do31d = nn.Dropout2d(p=0.2)

        self.upconv2 = nn.ConvTranspose2d(32, 32, kernel_size=3, padding=1, stride=2, output_padding=1)
        self.conv22d = nn.ConvTranspose2d(64, 32, kernel_size=3, padding=1)
        self.bn22d = nn.BatchNorm2d(32)
        self.do22d = nn.Dropout2d(p=0.2)
        self.conv21d = nn.ConvTranspose2d(32, 16, kernel_size=3, padding=1)
        self.bn21d = nn.BatchNorm2d(16)
        self.do21d = nn.Dropout2d(p=0.2)

        self.upconv1 = nn.ConvTranspose2d(16, 16, kernel_size=3, padding=1, stride=2, output_padding=1)
        self.conv12d = nn.ConvTranspose2d(32, 16, kernel_size=3, padding=1)
        self.bn12d = nn.BatchNorm2d(16)
        self.do12d = nn.Dropout2d(p=0.2)
        self.conv11d = nn.ConvTranspose2d(16, label_nbr, kernel_size=3, padding=1)
        self.sm = nn.LogSoftmax(dim=1)

    def _encode(self, x: torch.Tensor):
        x11 = self.do11(F.relu(self.bn11(self.conv11(x))))
        x12 = self.do12(F.relu(self.bn12(self.conv12(x11))))
        x1p = F.max_pool2d(x12, kernel_size=2, stride=2)

        x21 = self.do21(F.relu(self.bn21(self.conv21(x1p))))
        x22 = self.do22(F.relu(self.bn22(self.conv22(x21))))
        x2p = F.max_pool2d(x22, kernel_size=2, stride=2)

        x31 = self.do31(F.relu(self.bn31(self.conv31(x2p))))
        x32 = self.do32(F.relu(self.bn32(self.conv32(x31))))
        x33 = self.do33(F.relu(self.bn33(self.conv33(x32))))
        x3p = F.max_pool2d(x33, kernel_size=2, stride=2)

        x41 = self.do41(F.relu(self.bn41(self.conv41(x3p))))
        x42 = self.do42(F.relu(self.bn42(self.conv42(x41))))
        x43 = self.do43(F.relu(self.bn43(self.conv43(x42))))
        x4p = F.max_pool2d(x43, kernel_size=2, stride=2)
        return x12, x22, x33, x43, x4p

    def forward(self, x1: torch.Tensor, x2: torch.Tensor) -> torch.Tensor:
        x12_1, x22_1, x33_1, x43_1, _ = self._encode(x1)
        x12_2, x22_2, x33_2, x43_2, x4p = self._encode(x2)

        x4d = self.upconv4(x4p)
        x4d = F.pad(x4d, (0, x43_1.size(3) - x4d.size(3), 0, x43_1.size(2) - x4d.size(2)), mode="replicate")
        x4d = torch.cat((x4d, torch.abs(x43_1 - x43_2)), dim=1)
        x43d = self.do43d(F.relu(self.bn43d(self.conv43d(x4d))))
        x42d = self.do42d(F.relu(self.bn42d(self.conv42d(x43d))))
        x41d = self.do41d(F.relu(self.bn41d(self.conv41d(x42d))))

        x3d = self.upconv3(x41d)
        x3d = F.pad(x3d, (0, x33_1.size(3) - x3d.size(3), 0, x33_1.size(2) - x3d.size(2)), mode="replicate")
        x3d = torch.cat((x3d, torch.abs(x33_1 - x33_2)), dim=1)
        x33d = self.do33d(F.relu(self.bn33d(self.conv33d(x3d))))
        x32d = self.do32d(F.relu(self.bn32d(self.conv32d(x33d))))
        x31d = self.do31d(F.relu(self.bn31d(self.conv31d(x32d))))

        x2d = self.upconv2(x31d)
        x2d = F.pad(x2d, (0, x22_1.size(3) - x2d.size(3), 0, x22_1.size(2) - x2d.size(2)), mode="replicate")
        x2d = torch.cat((x2d, torch.abs(x22_1 - x22_2)), dim=1)
        x22d = self.do22d(F.relu(self.bn22d(self.conv22d(x2d))))
        x21d = self.do21d(F.relu(self.bn21d(self.conv21d(x22d))))

        x1d = self.upconv1(x21d)
        x1d = F.pad(x1d, (0, x12_1.size(3) - x1d.size(3), 0, x12_1.size(2) - x1d.size(2)), mode="replicate")
        x1d = torch.cat((x1d, torch.abs(x12_1 - x12_2)), dim=1)
        x12d = self.do12d(F.relu(self.bn12d(self.conv12d(x1d))))
        x11d = self.conv11d(x12d)
        return self.sm(x11d)

    def predict_proba(self, x1: torch.Tensor, x2: torch.Tensor) -> torch.Tensor:
        """Return change probability in [0, 1] of shape (B, H, W)."""
        log_probs = self.forward(x1, x2)
        return torch.exp(log_probs[:, 1, :, :]).clamp(0.0, 1.0)


def load_siam_unet_diff(weights_path: Path, device: str = "cpu") -> SiamUnetDiff:
    """Load pretrained HZDR-FWGEL/UCD-LEVIRCD256-SiamUDiff safetensors with strict=True."""
    raw = load_file(str(weights_path))
    cleaned = {}
    for k, v in raw.items():
        if k.startswith("CD_model."):
            cleaned[k[len("CD_model."):]] = v
        else:
            cleaned[k] = v
    model = SiamUnetDiff(input_nbr=3, label_nbr=2)
    model.load_state_dict(cleaned, strict=True)
    model.eval().to(device)
    for p in model.parameters():
        p.requires_grad = False
    return model
