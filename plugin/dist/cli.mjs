#!/usr/bin/env node
import {
  main
} from "./chunk-JHZ3BPOP.mjs";
import "./chunk-L5ZHZRUO.mjs";
import "./chunk-ANL6KM7D.mjs";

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
