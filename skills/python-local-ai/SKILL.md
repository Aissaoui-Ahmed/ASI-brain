---
name: python-local-ai
description: "Python standards, PyTorch device/VRAM management, local LLM inference (Ollama/llama.cpp), Gradio app separation, and FastMCP stdio server development. Use when writing Python AI tools, Gradio UIs, or MCP servers."
triggers: [python, pytorch, gradio, fastapi, fastmcp, pyproject.toml, uv]
---

# Python & Local AI (PyTorch / Gradio / MCP) Skill

## Environment & Python Standards
- Use `uv` / `uvx` or isolated virtual environments; pin dependency versions (`torch`, `transformers`, `gradio`, `mcp`) cleanly in `pyproject.toml` or `requirements.txt`.
- Write type-annotated Python (`typing` / Python 3.10+ unions `str | None`), use `pathlib.Path` for file paths, and handle missing files or corrupted inputs with clear exceptions.

## PyTorch, CUDA & Local Inference (Ollama / llama.cpp / Vision & 3D Models)
- Explicitly manage device placement (`device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"`) and dtype (`torch.float16` / `torch.bfloat16` on GPU; `torch.float32` on CPU).
- Wrap inference functions with `@torch.inference_mode()` (or `torch.no_grad()`) and call `torch.cuda.empty_cache()` after heavy batch/3D/segmentation runs (e.g., BiRefNet, TRELLIS.2) to prevent VRAM OOM crashes.
- Load heavy models once at startup (singleton/lifespan) rather than reloading inside request handlers.
- For local LLMs (`llama.cpp` / `Ollama`), keep system prompts and MCP tool schemas compact, enable `--jinja` for tool-calling templates, and tune context size (`-c`) to fit available VRAM/RAM.

## Gradio Apps
- Separate model inference logic from `gr.Blocks` / `gr.Interface` UI layout so core functions remain testable via CLI/API.
- Validate uploaded images/meshes, show progress (`gr.Progress()`), and avoid global mutable user state across concurrent sessions.

## MCP Server Development (`FastMCP`)
- Never write debug logs to `stdout` in `stdio` MCP servers—always log to `stderr` (`logging` or `sys.stderr`) so JSON-RPC framing is never corrupted.
- Write clear, concise docstrings and strict parameter type hints on every `@mcp.tool()` function so small local models (`Qwen3.5-4B` / `Qwen3-Coder`) call them accurately.

## Scripts & References
- Device and dtype probe script: [check_device.py](./scripts/check_device.py)
- FastMCP & `llama.cpp` configuration notes: [fastmcp-and-llama-cpp.md](./references/fastmcp-and-llama-cpp.md)
