#!/usr/bin/env node
import {
  main
} from "./chunk-GJGIPCDD.mjs";
import "./chunk-KQDFWAS4.mjs";
import "./chunk-PTBWC7CF.mjs";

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
