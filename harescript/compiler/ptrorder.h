#ifndef blex_webhare_compiler_ptrorder
#define blex_webhare_compiler_ptrorder
//---------------------------------------------------------------------------

#include <cstdint>
#include <map>
#include <set>

/** The compiler keeps many std::set / std::map containers keyed by pointer, and iterates them. Ordering them by
    address would make the generated code depend on the heap layout. Objects that are used that way derive from
    Sequenced<>, which gives them a creation sequence number, and are kept in SeqSet<T> / SeqMap<K, V> containers,
    which order them by it. Algorithms that don't use a container's comparator (std::sort, std::lower_bound,
    std::set_difference, ...) must be passed SeqLess<T> explicitly.

    Don't specialize std::less<T *> for this instead: libc++ (22) replaces std::less<T> by std::less<> in some
    std::set / std::map operations (insert, find) but not in others (count, lower_bound, hinted inserts), so a
    specialization is only used by part of the operations and the tree gets corrupted. */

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

/// Set of pointers to Sequenced<> objects, ordered by creation order
template <class T>
using SeqSet = std::set<T *, SeqLess<T> >;

/// Map keyed by pointers to Sequenced<> objects, ordered by creation order
template <class K, class V>
using SeqMap = std::map<K *, V, SeqLess<K> >;

} // End of namespace Compiler
} // End of namespace HareScript

//---------------------------------------------------------------------------
#endif
