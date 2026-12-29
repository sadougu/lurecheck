#!/usr/bin/env node
import {
  main
} from "./chunk-GN4DIBSJ.mjs";
import "./chunk-M4AKO5M5.mjs";
import "./chunk-WYMBMETH.mjs";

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
