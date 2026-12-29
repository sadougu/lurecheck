#!/usr/bin/env node
import {
  main
} from "./chunk-A5E2N7EW.mjs";
import "./chunk-WAF72HSX.mjs";
import "./chunk-OBUBAP7W.mjs";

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
