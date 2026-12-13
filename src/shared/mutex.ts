/**
 * Jednoduchý asynchronní zámek: zajistí, že se zápisové operace nad úložištěm
 * (hlasování, uzavření kola, generování dílu) nebudou prolínat.
 */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
