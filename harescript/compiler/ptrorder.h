#ifndef blex_webhare_compiler_ptrorder
#define blex_webhare_compiler_ptrorder
//---------------------------------------------------------------------------

#include <cstdint>
#include <functional>

/** The compiler keeps many std::set / std::map containers keyed by pointer, and iterates them. Ordering them by
    address would make the generated code depend on the heap layout. Objects that are used that way derive from
    Sequenced<>, which gives them a creation sequence number, and std::less<T *> is specialized to order by it (so
    the plain std::set<T *> and std::map<T *, ...> declarations are ordered by creation order). Algorithms that don't
    use the container's comparator (std::sort, std::lower_bound, ...) must be passed SeqLess<T> explicitly. */

namespace HareScript
{
namespace Compiler
{

/** Base class that numbers its instances in creation order (a counter per Tag and thread; copies are new objects) */
template <class Tag>
struct Sequenced
{
        uint64_t seq;  // 64 bits on every platform (size_t is 32 bits in WASM), so it can't wrap

        Sequenced() : seq(Next()) {}
        Sequenced(Sequenced const &) : seq(Next()) {}
        Sequenced &operator=(Sequenced const &) { return *this; }

    private:
        static uint64_t Next() { static thread_local uint64_t counter = 0; return ++counter; }
};

/** Orders pointers to objects derived from Sequenced<> by creation order (null pointers first) */
template <class T>
struct SeqLess
{
        bool operator()(T const *lhs, T const *rhs) const
        {
                return (lhs ? lhs->seq : 0) < (rhs ? rhs->seq : 0);
        }
};

namespace IL
{
struct Variable;
struct SSAVariable;
struct AssignSSAVariable;
struct ILInstruction;
struct BasicBlock;
}
struct Symbol;
struct CodeBlock;
namespace SymbolDefs
{
struct Library;
}

} // End of namespace Compiler
} // End of namespace HareScript

namespace std
{
#define HS_SEQ_LESS(T) \
        template <> struct less<HareScript::Compiler::T *> : HareScript::Compiler::SeqLess<HareScript::Compiler::T> {}; \
        template <> struct less<HareScript::Compiler::T const *> : HareScript::Compiler::SeqLess<HareScript::Compiler::T> {};

HS_SEQ_LESS(IL::Variable)
HS_SEQ_LESS(IL::SSAVariable)
HS_SEQ_LESS(IL::AssignSSAVariable)
HS_SEQ_LESS(IL::ILInstruction)
HS_SEQ_LESS(IL::BasicBlock)
HS_SEQ_LESS(Symbol)
HS_SEQ_LESS(CodeBlock)
HS_SEQ_LESS(SymbolDefs::Library)
#undef HS_SEQ_LESS
}

//---------------------------------------------------------------------------
#endif
