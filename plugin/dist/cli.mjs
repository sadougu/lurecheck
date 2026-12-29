#!/usr/bin/env node
import {
  main
} from "./chunk-ELDDY4KS.mjs";
import "./chunk-POMSK3HX.mjs";
import "./chunk-RVXHVLQA.mjs";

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
