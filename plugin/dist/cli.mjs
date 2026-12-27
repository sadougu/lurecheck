#!/usr/bin/env node
import {
  main
} from "./chunk-NBN3ZHSK.mjs";
import "./chunk-C3T7P2BF.mjs";
import "./chunk-24DB64CC.mjs";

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
