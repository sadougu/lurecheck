#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  main
} from "./chunk-GVRGSKAL.mjs";
import "./chunk-D56QGQFS.mjs";
import "./chunk-474X5CNC.mjs";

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
