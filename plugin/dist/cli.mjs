#!/usr/bin/env node
import {
  main
} from "./chunk-MRGKONDM.mjs";
import "./chunk-7ICHHXVI.mjs";
import "./chunk-AI2R7D6K.mjs";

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
