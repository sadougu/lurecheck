#!/usr/bin/env node
import {
  main
} from "./chunk-2JAMO3DI.mjs";
import "./chunk-25MISJIP.mjs";
import "./chunk-A4JNQNEO.mjs";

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
