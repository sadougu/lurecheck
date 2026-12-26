#!/usr/bin/env node
import {
  main
} from "./chunk-TMWT742S.mjs";
import "./chunk-X7X5SC5D.mjs";
import "./chunk-IKX53NWO.mjs";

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
