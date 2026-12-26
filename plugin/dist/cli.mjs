#!/usr/bin/env node
import {
  main
} from "./chunk-CMXLCOVG.mjs";
import "./chunk-2SHH72J5.mjs";
import "./chunk-AMN6M5F2.mjs";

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
