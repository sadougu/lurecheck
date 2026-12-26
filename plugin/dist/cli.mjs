#!/usr/bin/env node
import {
  main
} from "./chunk-LHRHIUOE.mjs";
import "./chunk-GZLB2W5F.mjs";
import "./chunk-R3Z755AL.mjs";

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
