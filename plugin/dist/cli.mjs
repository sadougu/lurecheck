#!/usr/bin/env node
import {
  main
} from "./chunk-YJEVJVFX.mjs";
import "./chunk-DL6RLP5K.mjs";
import "./chunk-WXPUCC2W.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
