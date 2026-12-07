#!/usr/bin/env bash
set +u
source /home/pjh/gpu-env.sh
exec /home/pjh/llama.cpp/build-cuda/bin/llama-server \
  --model /home/pjh/models/qwen4-35b/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf \
  --alias qwen4-35b --host 127.0.0.1 --port 8080 \
  --n-gpu-layers 99 --ctx-size 8192 --threads 8 \
  --reasoning off --no-reasoning-preserve
