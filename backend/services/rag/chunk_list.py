class ChunkList(list):
    def __radd__(self, other):
        if isinstance(other, str):
            formatted = "\n\n".join(f"--- Chunk {i + 1} ({len(c)} chars) ---\n{c}" for i, c in enumerate(self))
            return f"{other}(Total: {len(self)})\n\n{formatted}"
        return NotImplemented

    def __add__(self, other):
        if isinstance(other, str):
            return str(self) + other
        return ChunkList(super().__add__(other))


if __name__ == "__main__":
    chunks = ChunkList(["sample chunk one", "sample chunk two"])
    print("chunks: " + chunks)

"""
from services.rag.chunk_list import ChunkList

chunks = ChunkList(["first chunk", "second chunk"])
print("chunks: " + chunks)
"""
