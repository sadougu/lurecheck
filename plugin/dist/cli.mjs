#!/usr/bin/env node
import {
  main
} from "./chunk-TRY2WOVR.mjs";
import "./chunk-LMW3YD46.mjs";
import "./chunk-O3ET77QD.mjs";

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
