#!/usr/bin/env node
import {
  main
} from "./chunk-QQD5F7FR.mjs";
import "./chunk-4IKNBNLY.mjs";
import "./chunk-NSYXK5A3.mjs";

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
