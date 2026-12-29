#!/usr/bin/env node
import {
  main
} from "./chunk-NJWLZZDF.mjs";
import "./chunk-Z52PKY76.mjs";
import "./chunk-ZJGU7VPR.mjs";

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
