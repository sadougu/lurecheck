#!/usr/bin/env node
import {
  main
} from "./chunk-MRRGCX6W.mjs";
import "./chunk-YDU52THT.mjs";
import "./chunk-XCOB6R2B.mjs";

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
