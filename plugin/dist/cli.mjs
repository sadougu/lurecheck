#!/usr/bin/env node
import {
  main
} from "./chunk-MH43MYY6.mjs";
import "./chunk-K46V7RDC.mjs";
import "./chunk-W7SV2WZS.mjs";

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
