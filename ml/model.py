"""The detector network: small enough to run in plain JavaScript."""
import torch
from torch import nn

from common import MELS

KERNEL = 5
DILATIONS = (1, 2, 4, 8)
CHANNELS = 48
# Frames of future sound the score for a frame depends on
LOOKAHEAD = 1 + 1 + sum(d * (KERNEL - 1) // 2 for d in DILATIONS)


class PopNet(nn.Module):
    """[batch, frames, MELS] -> score (logit) per frame, same length."""

    def __init__(self):
        super().__init__()
        self.c1 = nn.Sequential(nn.Conv2d(1, 12, (3, 5), (1, 2), (1, 0)), nn.BatchNorm2d(12))
        self.c2 = nn.Sequential(nn.Conv2d(12, 20, (3, 5), (1, 2), (1, 0)), nn.BatchNorm2d(20))
        bins = ((MELS - 5) // 2 + 1 - 5) // 2 + 1
        self.mix = nn.Sequential(nn.Conv1d(20 * bins, CHANNELS, 1), nn.BatchNorm1d(CHANNELS))
        self.blocks = nn.ModuleList(
            nn.ModuleList([
                nn.Conv1d(CHANNELS, CHANNELS, KERNEL, padding=d * (KERNEL - 1) // 2, dilation=d, groups=CHANNELS),
                nn.Sequential(nn.Conv1d(CHANNELS, CHANNELS, 1), nn.BatchNorm1d(CHANNELS)),
            ])
            for d in DILATIONS
        )
        self.drop = nn.Dropout(0.1)
        self.out = nn.Conv1d(CHANNELS, 1, 1)

    def forward(self, x):
        x = torch.relu(self.c1(x.unsqueeze(1)))
        x = torch.relu(self.c2(x))
        x = torch.relu(self.mix(x.permute(0, 1, 3, 2).flatten(1, 2)))
        for depth, point in self.blocks:
            x = x + torch.relu(point(depth(x)))
        return self.out(self.drop(x)).squeeze(1)
