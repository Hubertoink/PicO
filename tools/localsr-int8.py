"""Rebuild PicO's AMD X1 model from LocalSR Photo S. Run from the project root.

Development only. Requires onnx, onnxruntime, numpy and Pillow.
Weights by Hermes Reisner, CC BY 4.0. See ui/LocalSR-LICENSE.txt.
"""
import hashlib
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as rt
from onnx import numpy_helper
from onnxruntime.quantization import CalibrationDataReader, quantize_static, QuantType
from PIL import Image, ImageOps

SIZE = 192
src = Path("src-tauri/localsr_photo_s.onnx")
dst = src.with_name("localsr_photo_s_int8.onnx")
assert hashlib.sha256(src.read_bytes()).hexdigest() == "ad4a2484e61f08298ac02838134fffabceb369932111ead60ed29837a0d11cd9"


def sample(path):
    with Image.open(path) as image:
        rgb = ImageOps.fit(image.convert("RGB"), (SIZE, SIZE))
        return {"input": np.asarray(rgb, dtype=np.float32).transpose(2, 0, 1)[None] / 255}


class Photos(CalibrationDataReader):
    def __init__(self):
        self.images = iter(sorted(Path("entwurf/fotos").glob("*.jpg")))

    def get_next(self):
        path = next(self.images, None)
        return sample(path) if path else None


model = onnx.load(src)
for tensor, side in [(model.graph.input[0], SIZE), (model.graph.output[0], SIZE * 4)]:
    for dim in tensor.type.tensor_type.shape.dim[2:]:
        dim.dim_value = side
# Keep interpolation and residual reconstruction in FP32. Quantizing the
# last convolution before pixel shuffle amplifies errors on Phoenix.
exclude = [n.name for n in model.graph.node
           if n.name.startswith(("/base/", "/head/")) or n.name == "/Add_1"]
options = {"ActivationSymmetric": True, "WeightSymmetric": True}


def quantize():
    quantize_static(onnx.load_from_string(model.SerializeToString()), dst, Photos(), activation_type=QuantType.QInt8,
                    weight_type=QuantType.QInt8, op_types_to_quantize=["Conv", "Add", "Relu"],
                    nodes_to_exclude=exclude, extra_options=options)


quantize()
# X1 uses signed, symmetric, power-of-two scales. Requantize from the original
# weights, not the previously rounded values.
scales = {}
for item in onnx.load(dst).graph.initializer:
    name = item.name.removesuffix("_scale")
    if item.name != name and not name.endswith(".bias"):
        scale = np.float32(2 ** np.rint(np.log2(numpy_helper.to_array(item))))
        scales[name] = [{"scale": np.array(scale), "zero_point": np.array(0,dtype=np.int8)}]
options["TensorQuantOverrides"] = scales
quantize()
quant = onnx.load(dst)
quant.doc_string += " | PicO: static 192x192, INT8 QDQ, calibrated on project samples."
onnx.checker.check_model(quant)
onnx.save(quant, dst)
feed = sample("tests/astronaut.png")
ref, test = [rt.InferenceSession(str(p), providers=["CPUExecutionProvider"]).run(None, feed)[0].clip(0, 1)
             for p in (src, dst)]
psnr = -10 * np.log10(np.mean((ref - test) ** 2))
print(dst, hashlib.sha256(dst.read_bytes()).hexdigest(), "PSNR vs FP32", psnr)
assert psnr > 32
