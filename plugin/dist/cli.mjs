#!/usr/bin/env node
import {
  main
} from "./chunk-27R4H2FP.mjs";
import "./chunk-BNFOSAZN.mjs";
import "./chunk-4YQ6GIW3.mjs";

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
