#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  main
} from "./chunk-3X26TZ6M.mjs";
import "./chunk-5CL6GDOA.mjs";
import "./chunk-3QYTBE4E.mjs";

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
