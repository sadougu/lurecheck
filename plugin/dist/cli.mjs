#!/usr/bin/env node
import {
  main
} from "./chunk-3CACT4FH.mjs";
import "./chunk-LAZHT2SH.mjs";
import "./chunk-LZSBNO5V.mjs";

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
