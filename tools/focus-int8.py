"""Build static AMD X1 variants of the two PicO focus models.

Run from the repo root with numpy, Pillow, onnx and onnxruntime.
The output is a signed luminance residual, not a display image.
"""
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as rt
from onnx import numpy_helper
from onnxruntime.quantization import CalibrationDataReader, QuantType, quantize_static
from PIL import Image, ImageOps
from xdna_quant import quantize_biases


def sample(path):
    with Image.open(path) as image:
        gray = ImageOps.fit(image.convert("L"), (256, 256))
        return {"input": np.asarray(gray, dtype=np.float32)[None, None] / 255}


class Photos(CalibrationDataReader):
    def __init__(self):
        self.images = iter(sorted(Path("entwurf/fotos").glob("*.jpg")))

    def get_next(self):
        path = next(self.images, None)
        return sample(path) if path else None


def build(mode):
    src = Path(f"src-tauri/focus_{mode}.onnx")
    dst = src.with_stem(src.stem + "_int8")
    model = onnx.load(src)
    for tensor in (model.graph.input[0], model.graph.output[0]):
        for dim in tensor.type.tensor_type.shape.dim[2:]:
            dim.dim_value = 256
    # Keep the high-pass filter and output scaling in FP32.
    options = {"ActivationSymmetric": True, "WeightSymmetric": True}

    def quantize():
        quantize_static(onnx.load_from_string(model.SerializeToString()), dst, Photos(),
                        activation_type=QuantType.QInt8, weight_type=QuantType.QInt8,
                        op_types_to_quantize=["Conv", "Relu"], extra_options=options)

    quantize()
    overrides = {}
    for item in onnx.load(dst).graph.initializer:
        name = item.name.removesuffix("_scale")
        if item.name != name and not name.endswith(".bias"):
            # Reserve the full weight range but clip activation outliers so
            # low-contrast facial detail gets enough quantization levels.
            span = numpy_helper.to_array(item) * (1 if name.endswith(".weight") else .65)
            scale = np.float32(2 ** np.rint(np.log2(span)))
            overrides[name] = [{"scale": np.array(scale), "zero_point": np.array(0, dtype=np.int8)}]
    options["TensorQuantOverrides"] = overrides
    quantize()
    quant = quantize_biases(onnx.load(dst))
    onnx.checker.check_model(quant)
    onnx.save(quant, dst)
    for photo in ("tests/astronaut.png", "ui/manarola.jpg"):
        feed = sample(photo)
        ref, test = [rt.InferenceSession(str(p), providers=["CPUExecutionProvider"]).run(None, feed)[0]
                     for p in (src, dst)]
        error = np.sqrt(np.mean((ref-test)**2))
        ratio = error / np.sqrt(np.mean(ref**2))
        print(mode, photo, "RMSE in luma levels", error*255, "relative error", ratio)
        assert test.shape == (1, 1, 256, 256) and test.min() < 0 < test.max()
        assert error*255 < 1.5 and ratio < .45


for mode in ("defocus", "motion"):
    build(mode)
