#!/usr/bin/env node
import {
  main
} from "./chunk-QN32HHXO.mjs";
import "./chunk-K2344WJJ.mjs";
import "./chunk-S7RMIP6D.mjs";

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
