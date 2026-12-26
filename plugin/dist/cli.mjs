#!/usr/bin/env node
import {
  main
} from "./chunk-GTXACEPJ.mjs";
import "./chunk-CNBMV7TI.mjs";
import "./chunk-7IBJDP2O.mjs";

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
