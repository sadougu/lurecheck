#!/usr/bin/env node
import {
  main
} from "./chunk-5BZK4YQF.mjs";
import "./chunk-ELGMIJLR.mjs";
import "./chunk-DCYYO3PP.mjs";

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
