#!/usr/bin/env node
import {
  main
} from "./chunk-7VN6V4DG.mjs";
import "./chunk-BXQRHXC2.mjs";
import "./chunk-4WCUKSB7.mjs";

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
