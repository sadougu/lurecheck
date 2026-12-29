#!/usr/bin/env node
import {
  main
} from "./chunk-ZG3BSLRU.mjs";
import "./chunk-MOT2WOJK.mjs";
import "./chunk-K2NDJRLK.mjs";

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
