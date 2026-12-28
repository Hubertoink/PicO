"""Static signed INT8 convolution biases for AMD XDNA 1."""
import numpy as np
import onnx
from onnx import numpy_helper


def quantize_biases(model):
    # ORT defaults to INT32 biases. The Phoenix compiler expects signed
    # INT8 with an independent power-of-two scale for each bias tensor.
    graph = model.graph
    tensors = {t.name: t for t in graph.initializer}
    producers = {node.output[0]: node for node in graph.node}
    for node in graph.node:
        if node.op_type != "Conv" or len(node.input) < 3:
            continue
        bias = producers.get(node.input[2])
        if bias is None or bias.op_type != "DequantizeLinear":
            continue
        values, scale, zero = [numpy_helper.to_array(tensors[name]) for name in bias.input]
        assert values.dtype == np.int32 and not np.any(zero)
        original = values * scale
        span = max(np.max(np.abs(original)) / 127, 2**-24)
        step = np.float32(2 ** np.ceil(np.log2(span)))
        quantized = np.rint(original / step).astype(np.int8)
        for name, value in zip(bias.input, (quantized, np.array(step), np.array(0, dtype=np.int8))):
            tensors[name].CopyFrom(numpy_helper.from_array(value, name))
    del graph.value_info[:]
    return onnx.shape_inference.infer_shapes(model)
