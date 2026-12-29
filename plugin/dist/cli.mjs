#!/usr/bin/env node
import {
  main
} from "./chunk-VSNE5D5M.mjs";
import "./chunk-NR2CGDS6.mjs";
import "./chunk-7YO6AGBE.mjs";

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
