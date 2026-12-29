#!/usr/bin/env node
import {
  main
} from "./chunk-MF6S6BHW.mjs";
import "./chunk-7AFQWDAK.mjs";
import "./chunk-R2DLWLAQ.mjs";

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
