#!/usr/bin/env node
import {
  main
} from "./chunk-TNGS5S7X.mjs";
import "./chunk-3F7RAXI5.mjs";
import "./chunk-AWWBE6EY.mjs";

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
