#!/usr/bin/env node
import {
  main
} from "./chunk-ML4BB4KT.mjs";
import "./chunk-7KGWUMA6.mjs";
import "./chunk-U2IMPBJN.mjs";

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
