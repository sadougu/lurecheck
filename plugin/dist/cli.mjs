#!/usr/bin/env node
import {
  main
} from "./chunk-5QP7GH4I.mjs";
import "./chunk-RNEITTQW.mjs";
import "./chunk-UAR4TOPB.mjs";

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
