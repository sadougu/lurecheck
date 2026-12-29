#!/usr/bin/env node
import {
  main
} from "./chunk-DBRY6ISR.mjs";
import "./chunk-TUFSMKKI.mjs";
import "./chunk-3Y3V4AW4.mjs";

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
