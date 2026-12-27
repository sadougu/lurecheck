#!/usr/bin/env node
import {
  main
} from "./chunk-55V5XX6V.mjs";
import "./chunk-4R6AIJWS.mjs";
import "./chunk-SQB5NKUW.mjs";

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
