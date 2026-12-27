#!/usr/bin/env node
import {
  main
} from "./chunk-LFQNJDQZ.mjs";
import "./chunk-3Q7PQVCM.mjs";
import "./chunk-CW2LDDMC.mjs";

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
