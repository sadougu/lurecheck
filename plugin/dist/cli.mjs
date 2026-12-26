#!/usr/bin/env node
import {
  main
} from "./chunk-D2ESLCK6.mjs";
import "./chunk-AW2YHAPV.mjs";
import "./chunk-2QZ3DSCD.mjs";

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
