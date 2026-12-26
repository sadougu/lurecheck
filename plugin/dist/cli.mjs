#!/usr/bin/env node
import {
  main
} from "./chunk-76UABZPZ.mjs";
import "./chunk-44XAO76E.mjs";
import "./chunk-PISR5TXV.mjs";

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
