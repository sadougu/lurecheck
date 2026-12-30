#!/usr/bin/env node
import {
  main
} from "./chunk-HJ3MT5JA.mjs";
import "./chunk-NESYOKXM.mjs";
import "./chunk-O7VSXU7I.mjs";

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
