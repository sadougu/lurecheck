#!/usr/bin/env node
import {
  main
} from "./chunk-4EINI4Y7.mjs";
import "./chunk-GPOZEOXP.mjs";
import "./chunk-A7UCKZNY.mjs";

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
