#!/usr/bin/env node
import {
  main
} from "./chunk-5VALYDGU.mjs";
import "./chunk-BQNIJOK5.mjs";
import "./chunk-5PSFESJ6.mjs";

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
