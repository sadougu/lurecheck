#!/usr/bin/env node
import {
  main
} from "./chunk-74NRXSNQ.mjs";
import "./chunk-EFWSIN5Y.mjs";
import "./chunk-P2J5CNGB.mjs";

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
