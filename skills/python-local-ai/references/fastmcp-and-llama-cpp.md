# FastMCP & llama.cpp Notes

## Stdio MCP Server Logging
In `stdio` transport, `stdout` carries JSON-RPC messages. Any `print()` to `stdout` breaks the client parser.
```python
import logging
import sys

logging.basicConfig(stream=sys.stderr, level=logging.INFO)
logger = logging.getLogger("local-mcp")
```

## Tool Design for Small Local Models
- Keep parameter schemas flat with primitive types (`str`, `int`, `bool`) or typed lists.
- Keep docstrings under 1-2 clear sentences so models like `Qwen3.5-4B` or `Qwen3-Coder` allocate context to reasoning rather than oversized schemas.

## llama.cpp Serving Flags
- Pass `--jinja` when using chat templates with tool calling.
- Size `-c` (context window) and `-ngl` (GPU layers) to fit available VRAM/RAM without swapping.
