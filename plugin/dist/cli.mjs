#!/usr/bin/env node
import {
  main
} from "./chunk-YNT4KJQV.mjs";
import "./chunk-MKG36245.mjs";
import "./chunk-GFEXUN32.mjs";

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
