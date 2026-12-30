#!/usr/bin/env node
import {
  main
} from "./chunk-HY4R55MO.mjs";
import "./chunk-XORUOVRD.mjs";
import "./chunk-PVBGJMT3.mjs";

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
