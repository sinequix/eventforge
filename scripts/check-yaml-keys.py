"""Fail when a YAML stream repeats a key in a mapping.

Helm and most parsers keep the last value without saying so, which silently drops
settings. Reads rendered manifests from standard input. Needs PyYAML, assumed to
be part of the runner image: without it this check fails, it does not pass.
"""

import sys

import yaml


class StrictLoader(yaml.SafeLoader):
    pass


def construct_mapping(loader, node):
    seen = set()
    for key_node, _ in node.value:
        key = (key_node.tag, str(key_node.value))
        if key in seen:
            raise yaml.constructor.ConstructorError(
                None, None, f"duplicate key {key_node.value!r}", key_node.start_mark
            )
        seen.add(key)
    return loader.construct_mapping(node)


StrictLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, construct_mapping)


def check(stream):
    """Return the number of documents, or raise on invalid or duplicated input."""
    return sum(document is not None for document in yaml.load_all(stream, Loader=StrictLoader))


def main():
    try:
        documents = check(sys.stdin.read())
    except yaml.YAMLError as error:
        print(error, file=sys.stderr)
        return 1
    # An empty input means the render failed, not that it passed.
    if not documents:
        print("No YAML documents to check.", file=sys.stderr)
        return 1
    print(f"Checked {documents} YAML document(s): no duplicate keys.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
