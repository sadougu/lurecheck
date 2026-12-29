#!/usr/bin/env node
import {
  main
} from "./chunk-RCN4MCMB.mjs";
import "./chunk-FMB3L654.mjs";
import "./chunk-2FYAA4ZU.mjs";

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
