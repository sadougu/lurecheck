#!/usr/bin/env node
import {
  main
} from "./chunk-G5RRWQRR.mjs";
import "./chunk-VTI5BVCI.mjs";
import "./chunk-LKZTQ6RE.mjs";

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
