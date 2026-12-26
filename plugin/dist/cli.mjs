#!/usr/bin/env node
import {
  main
} from "./chunk-56C7FXLN.mjs";
import "./chunk-JCY7MPYD.mjs";
import "./chunk-7IV7EDI7.mjs";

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
