"""Rebuild PicO's two small residual CNNs with python tools/train-focus.py.

Training pairs are synthetic signals only. No photo is used for training.
Run from the repo root. This replaces both src-tauri/focus_*.onnx files.
Training environment: Python 3.13, PyTorch 2.13.0 (CPU), NumPy 2.5.1,
ONNX 1.24.0. The installed app needs none of these Python dependencies.
"""
import math
import time
from pathlib import Path

import onnx
import torch
from torch import nn
from torch.nn import functional as F

torch.set_num_threads(5)
torch.manual_seed(407)
batch, size = 16, 40
axis = torch.linspace(-1, 1, size)
y, x = torch.meshgrid(axis, axis, indexing="ij")
ky, kx = torch.meshgrid(torch.arange(-5., 6.), torch.arange(-5., 6.), indexing="ij")


def rand(n=1):
    return torch.rand(batch, n, 1, 1)


def signals():
    # Oriented edges, ridges and curved contours with independent contrast,
    # plus multiscale texture with a natural-image-like power spectrum.
    theta = rand(12) * math.pi
    axis = x * theta.cos() + y * theta.sin()
    d = axis - rand(12) * 2 + 1 + (rand(12) - .5) * (x*x + y*y)
    edge = torch.sigmoid(d * (25 + rand(12) * 140))
    line = torch.exp(-((d * (10 + rand(12) * 38)) ** 2))
    z = ((edge[:,:6] + line[:,6:]) * (rand(6)-.5)).sum(1,keepdim=True)
    texture = 0
    for level in (4, 9, 20, 40):
        noise = torch.randn(batch,1,level,level)
        texture = texture + F.interpolate(noise,size=size,mode="bicubic",align_corners=False) * (4/level)**.55
    z = z + texture * (.025 + .18 * rand())
    return ((z-z.mean((2,3),keepdim=True))*(.25+.75*rand())+rand()).clamp(0,1)


def degrade(clean, motion, refine=False):
    if motion:
        angle = math.pi*rand()
        if refine:
            # Include horizontal and vertical camera panning as well as
            # oblique subject movement.
            angle = torch.where(rand()<.35, (angle*2/math.pi).round()*math.pi/2, angle)
        dx = kx*angle.cos() + ky*angle.sin()
        dy = ky*angle.cos() - kx*angle.sin()
        half = .85 + rand()*3
        kernel = (half+.5-dx.abs()).clamp(0,1) * (1.-dy.abs()).clamp(0,1)
    else:
        radius = .8 + 2.45*rand()
        disk = (radius+.5-(kx*kx+ky*ky).sqrt()).clamp(0,1)
        gaussian = torch.exp(-.5*(kx*kx+ky*ky)/(.5*radius+.15)**2)
        kernel = torch.where(rand()<.5,disk,gaussian)
    kernel = kernel / kernel.sum((2,3),keepdim=True)
    padded = F.pad(clean.transpose(0,1),(5,5,5,5),mode="reflect")
    blurred = F.conv2d(padded,kernel,groups=batch).transpose(0,1)
    blurred = torch.where(rand()<.07,clean,blurred)
    return ((blurred + torch.randn_like(clean)*(.0005+.009*rand())).clamp(0,1)*255).round()/255


class Focus(nn.Module):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(nn.Conv2d(1,16,3,padding=1),nn.ReLU(),
            *[layer for _ in range(5) for layer in (nn.Conv2d(16,16,3,padding=1),nn.ReLU())],
            nn.Conv2d(16,1,3,padding=1))

    def forward(self, image):
        detail = image - F.avg_pool2d(image,3,stride=1,padding=1)
        return self.net(detail*16) / 8


models = [Focus().to(memory_format=torch.channels_last) for _ in range(2)]
opt = torch.optim.Adam([p for m in models for p in m.parameters()],lr=.002)
start = time.perf_counter()
for step in range(1, 6001):
    if step==3001:
        opt = torch.optim.Adam(models[1].parameters(),lr=.0008)
    if step==5100:
        opt.param_groups[0]["lr"] *= .25
    if step in (1800,2600):
        opt.param_groups[0]["lr"] *= .35
    sharp = signals().contiguous(memory_format=torch.channels_last)
    opt.zero_grad()
    losses = []
    for motion,model in enumerate(models):
        if step>3000 and not motion:
            continue
        soft = degrade(sharp,motion,step>3000).contiguous(memory_format=torch.channels_last)
        error = (soft + model(soft) - sharp)[:,:,6:-6,6:-6]
        loss = error.abs().mean() + 2*error.square().mean()
        loss.backward()
        losses.append(float(loss.detach()))
    opt.step()
    if step == 10 or step % 100 == 0:
        print(step, *losses, round(time.perf_counter()-start,1), flush=True)
    if step == 6000:
        for model,name in zip(models, ("defocus","motion")):
            path = Path(f"src-tauri/focus_{name}.onnx")
            torch.onnx.export(model,torch.zeros(1,1,64,64),str(path),
                input_names=["input"],output_names=["output"],opset_version=17,dynamo=False,
                dynamic_axes={k:{2:"height",3:"width"} for k in ("input","output")})
            onnx.checker.check_model(onnx.load(path))
