#!/usr/bin/env node
import {
  main
} from "./chunk-4UCG54S4.mjs";
import "./chunk-ILVPSSJ6.mjs";
import "./chunk-B7BCNRLX.mjs";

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
