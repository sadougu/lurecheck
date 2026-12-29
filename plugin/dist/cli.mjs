#!/usr/bin/env node
import {
  main
} from "./chunk-2B3ZAQDF.mjs";
import "./chunk-JBP6FXT2.mjs";
import "./chunk-FTG5OLZI.mjs";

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
