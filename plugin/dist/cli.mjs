#!/usr/bin/env node
import {
  main
} from "./chunk-ZT2JBZ4Y.mjs";
import "./chunk-PMBWPDXG.mjs";
import "./chunk-2ZNDE3TD.mjs";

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
